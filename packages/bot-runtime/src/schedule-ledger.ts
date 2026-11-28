import { DatabaseSync } from "node:sqlite";

export type BotGrantStatus = "enabled" | "disabled" | "revoked";
export type BotScheduleLedgerStatus = "active" | "paused" | "revoked" | "deleted";

export interface BotScheduleOwnerRow {
  readonly scheduleId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly resourceId: string;
  readonly status: BotScheduleLedgerStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type ScheduleTriggerGateResult =
  | { readonly allowed: true; readonly owner: BotScheduleOwnerRow }
  | { readonly allowed: false; readonly reason: string; readonly owner?: BotScheduleOwnerRow };

/**
 * Authoritative local control ledger backed by Node built-in `node:sqlite`.
 * Kept physically separate from Mastra's `mastra.sqlite` per ADR-3.
 */
export class BotScheduleLedger {
  readonly #db: DatabaseSync;
  #closed = false;

  constructor(dbPath: string) {
    this.#db = new DatabaseSync(dbPath);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS bot_grants (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'revoked')),
        grant_epoch INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id)
      );

      CREATE TABLE IF NOT EXISTS bot_schedules (
        schedule_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked', 'deleted')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_bot_schedules_owner
        ON bot_schedules (bot_id, account_id, status);
    `);
  }

  setGrantStatus(
    botId: string,
    accountId: string,
    status: BotGrantStatus,
    grantEpoch = 1,
    now = Date.now(),
  ): void {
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
  }

  getGrantStatus(botId: string, accountId: string): { status: BotGrantStatus; grantEpoch: number } | null {
    const row = this.#db
      .prepare("SELECT status, grant_epoch FROM bot_grants WHERE bot_id = ? AND account_id = ?")
      .get(botId, accountId) as { status: BotGrantStatus; grant_epoch: number } | undefined;
    if (!row) return null;
    return { status: row.status, grantEpoch: row.grant_epoch };
  }

  registerSchedule(input: {
    scheduleId: string;
    botId: string;
    accountId: string;
    agentId: string;
    threadId: string;
    resourceId: string;
    status?: BotScheduleLedgerStatus;
    now?: number;
  }): void {
    const ts = input.now ?? Date.now();
    this.#db
      .prepare(`
        INSERT INTO bot_schedules (
          schedule_id, bot_id, account_id, agent_id, thread_id, resource_id, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(schedule_id) DO UPDATE SET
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
        input.status ?? "active",
        ts,
        ts,
      );
  }

  getScheduleOwner(scheduleId: string): BotScheduleOwnerRow | null {
    const row = this.#db
      .prepare(`
        SELECT schedule_id, bot_id, account_id, agent_id, thread_id, resource_id, status, created_at, updated_at
        FROM bot_schedules
        WHERE schedule_id = ?
      `)
      .get(scheduleId) as
      | {
          schedule_id: string;
          bot_id: string;
          account_id: string;
          agent_id: string;
          thread_id: string;
          resource_id: string;
          status: BotScheduleLedgerStatus;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      scheduleId: row.schedule_id,
      botId: row.bot_id,
      accountId: row.account_id,
      agentId: row.agent_id,
      threadId: row.thread_id,
      resourceId: row.resource_id,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  markScheduleStatus(scheduleId: string, status: BotScheduleLedgerStatus, now = Date.now()): void {
    this.#db
      .prepare("UPDATE bot_schedules SET status = ?, updated_at = ? WHERE schedule_id = ?")
      .run(status, now, scheduleId);
  }

  revokeUserGrant(botId: string, accountId: string, nextGrantEpoch: number, now = Date.now()): void {
    this.#db.exec("BEGIN IMMEDIATE;");
    try {
      this.setGrantStatus(botId, accountId, "revoked", nextGrantEpoch, now);
      this.#db
        .prepare(`
          UPDATE bot_schedules
          SET status = 'revoked', updated_at = ?
          WHERE bot_id = ? AND account_id = ? AND status IN ('active', 'paused')
        `)
        .run(now, botId, accountId);
      this.#db.exec("COMMIT;");
    } catch (error) {
      this.#db.exec("ROLLBACK;");
      throw error;
    }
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

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }
}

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

/**
 * Creates a Mastra `schedules.prepare` hook that enforces authoritative `ledger.sqlite`
 * authorization and scope pinning before every schedule fire.
 * Returns `null` when unauthorized or missing from ledger (fail-closed).
 */
export function createLedgerSchedulePrepareHook(
  ledger: BotScheduleLedger,
  options: {
    onDecision?: (event: SchedulePrepareDecisionEvent) => void;
    isPolicyFresh?: () => boolean;
  } = {},
) {
  return async (ctx: SchedulePrepareHookContext): Promise<{ threadId: string; resourceId: string } | null> => {
    if (options.isPolicyFresh && !options.isPolicyFresh()) {
      options.onDecision?.({
        scheduleId: ctx.schedule.id,
        agentId: ctx.agentId,
        allowed: false,
        reason: "policy_expired",
        triggerKind: ctx.trigger.kind,
      });
      return null;
    }

    const gate = ledger.checkScheduleTriggerAllowed(ctx.schedule.id, ctx.agentId);
    if (!gate.allowed) {
      options.onDecision?.({
        scheduleId: ctx.schedule.id,
        agentId: ctx.agentId,
        allowed: false,
        reason: gate.reason,
        accountId: gate.owner?.accountId,
        botId: gate.owner?.botId,
        triggerKind: ctx.trigger.kind,
      });
      return null;
    }

    // Cross-check Mastra schedule row scope if loaded, then pin to ledger truth.
    if (
      (typeof ctx.schedule.threadId === "string" && ctx.schedule.threadId !== gate.owner.threadId) ||
      (typeof ctx.schedule.resourceId === "string" && ctx.schedule.resourceId !== gate.owner.resourceId)
    ) {
      options.onDecision?.({
        scheduleId: ctx.schedule.id,
        agentId: ctx.agentId,
        allowed: false,
        reason: "schedule_scope_mismatch",
        accountId: gate.owner.accountId,
        botId: gate.owner.botId,
        triggerKind: ctx.trigger.kind,
      });
      return null;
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
    return {
      threadId: gate.owner.threadId,
      resourceId: gate.owner.resourceId,
    };
  };
}
