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
export type ScheduleTriggerGateResult = {
    readonly allowed: true;
    readonly owner: BotScheduleOwnerRow;
} | {
    readonly allowed: false;
    readonly reason: string;
    readonly owner?: BotScheduleOwnerRow;
};
/**
 * Authoritative local control ledger backed by Node built-in `node:sqlite`.
 * Kept physically separate from Mastra's `mastra.sqlite` per ADR-3.
 */
export declare class BotScheduleLedger {
    #private;
    constructor(dbPath: string);
    setGrantStatus(botId: string, accountId: string, status: BotGrantStatus, grantEpoch?: number, now?: number): void;
    getGrantStatus(botId: string, accountId: string): {
        status: BotGrantStatus;
        grantEpoch: number;
    } | null;
    registerSchedule(input: {
        scheduleId: string;
        botId: string;
        accountId: string;
        agentId: string;
        threadId: string;
        resourceId: string;
        status?: BotScheduleLedgerStatus;
        now?: number;
    }): void;
    getScheduleOwner(scheduleId: string): BotScheduleOwnerRow | null;
    markScheduleStatus(scheduleId: string, status: BotScheduleLedgerStatus, now?: number): void;
    revokeUserGrant(botId: string, accountId: string, nextGrantEpoch: number, now?: number): void;
    checkScheduleTriggerAllowed(scheduleId: string, agentId?: string): ScheduleTriggerGateResult;
    close(): void;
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
export declare function createLedgerSchedulePrepareHook(ledger: BotScheduleLedger, options?: {
    onDecision?: (event: SchedulePrepareDecisionEvent) => void;
    isPolicyFresh?: () => boolean;
}): (ctx: SchedulePrepareHookContext) => Promise<{
    threadId: string;
    resourceId: string;
} | null>;
