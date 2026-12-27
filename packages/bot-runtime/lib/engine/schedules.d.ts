import { type BotSchedule } from "@dsh-mobile/protocol";
import type { Schedules } from "@mastra/core/schedules";
import type { BotAdmissionController } from "../admission.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import type { BotScheduleInput, BotSchedulePatch } from "./types.ts";
/** The ledger owns grants, quotas and suspension. Mastra owns the timer and prompt. */
export declare class BotSchedules {
    #private;
    private readonly ledger;
    private readonly timers;
    private readonly now;
    private readonly nodeId;
    private readonly admission?;
    constructor(ledger: BotLedger, timers: Schedules, now: () => number, nodeId: string, admission?: BotAdmissionController | undefined);
    assertEnabled(scope: BotActorScope): void;
    private owner;
    private audit;
    list(scope: BotActorScope, threadId?: string): Promise<BotSchedule[]>;
    create(scope: BotActorScope, spec: BotScheduleInput, thread: {
        threadId: string;
        resourceId: string;
    }): Promise<BotSchedule>;
    update(scope: BotActorScope, id: string, patch: BotSchedulePatch): Promise<BotSchedule>;
    stop(scope: BotActorScope, id: string, action: "pause" | "delete"): Promise<void>;
    /** Background revocation and recovery must continue even when a timer is unavailable. */
    pauseTimer(id: string): Promise<void>;
}
