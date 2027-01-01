import { type BotCoordResults, type BotWorkContext, type BotWorkEntry, type BotWorkViewFrame } from '@dsh-mobile/protocol';
import type { BotAuthenticatedSession } from './admission.ts';
import type { CoordService } from './coord-service.ts';
import type { DispatchConfigService } from './dispatch-config-service.ts';
import type { BotDshDispatch } from './dsh-dispatch.ts';
import type { BotLedger } from './ledger.ts';
import type { WorkHandoff } from './engine/work-handoff.ts';
import type { WorkSource } from './work-read.ts';
type Plan = BotCoordResults['bot/coord/plan'];
/** Private to a single authenticated work connection. No business operation is exposed on the read tool. */
export declare class OriginalWork {
    private readonly actor;
    private readonly ledger;
    private readonly coord;
    private readonly config;
    private readonly dsh;
    private readonly now;
    private readonly send;
    private proposal?;
    private plan?;
    private display?;
    constructor(actor: BotAuthenticatedSession, ledger: BotLedger, coord: CoordService, config: DispatchConfigService | undefined, dsh: BotDshDispatch, now: () => number, send: (frame: BotWorkViewFrame) => boolean);
    private get enabled();
    previews(): WorkSource;
    rememberPlan(plan: Plan): void;
    private currentPlan;
    clear(): void;
    refresh(): void;
    entry(viewRef: string, entryRef: string, signal: AbortSignal): BotWorkEntry | Promise<{
        kind: "dispatch";
        threadId: string;
        confirmId: string;
        revision: number;
    } | {
        kind: "preview";
        threadId: string;
        previewId: string;
        revision: number;
        originRef: string;
        originRevision: number;
    } | {
        kind: "workbench";
        hostId: string;
        sessionId: string;
        interactionKey: string;
    } | {
        kind: "plan";
        threadId: string;
        goalId: string;
        itemId: string;
        revision: number;
    } | {
        kind: "session";
        hostId: string;
        sessionId: string;
    }> | undefined;
    private show;
    forTurn(turnId: string, requestId: string, context: BotWorkContext | undefined, signal: AbortSignal, check: () => void): WorkHandoff | undefined;
}
export {};
