import { type BotToolTraceAvailable, type BotToolTraceEvent } from '@dsh-mobile/protocol';
import type { BotToolMap } from '../capabilities/registry.ts';
import type { BotTurnUsageDetails } from './turn-usage.ts';
type Label = BotToolTraceEvent['label'];
type Status = NonNullable<BotToolTraceEvent['status']> | 'skipped';
export declare function serviceLabel(service: unknown): Label;
export declare function toolLabel(name: string, approval?: boolean): Label;
export declare function observeModel<T extends object>(model: T, request: () => void, receipt?: (usage: unknown) => void): T;
/** One private turn. Reserve sequence numbers at dispatch, even when replies finish out of order. */
export declare class TurnTrace {
    private readonly now;
    private readonly startedAt;
    private readonly signal;
    private readonly events;
    private readonly dispatches;
    private readonly steps;
    private total;
    private mounted;
    private requests;
    private calls;
    private truncated;
    private complete;
    discoveries: number;
    constructor(now: () => number, startedAt: number, signal: AbortSignal);
    private push;
    request(tools: BotToolMap, service?: (id: string) => Label | undefined): void;
    usage(raw: unknown, usage: BotTurnUsageDetails | undefined, step?: boolean): void;
    begin(label: Label): ((status: Status) => void) | undefined;
    startDispatch(id: string): void;
    finishDispatch(id: string, status: 'ok' | 'unknown'): void;
    invoke<T>(label: Label, run: () => PromiseLike<T>, signal?: AbortSignal): Promise<T>;
    /** Observe selected service methods after tool validation. Keep class receivers and all other methods intact. */
    service<T extends object>(service: T, methods: Partial<Record<keyof T, Label>>): T;
    snapshot(cancelled: boolean): BotToolTraceAvailable;
}
export {};
