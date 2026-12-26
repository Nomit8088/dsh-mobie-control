import { type BotRouteListArgs, type BotRouteSelectArgs, type BotRouteSelectResponse } from '@dsh-mobile/protocol';
import type { ExecutionTargets } from './execution-target.ts';
import type { RouteChoice } from './engine/types.ts';
/** A single live turn on its initiating socket. Only the original tool can consume a choice. */
export declare class RouteOptions {
    #private;
    readonly threadId: string;
    readonly sourceMessageId: string;
    private readonly targets;
    private readonly checkAccess;
    private readonly signal;
    readonly intentId: `${string}-${string}-${string}-${string}-${string}`;
    constructor(threadId: string, sourceMessageId: string, targets: ExecutionTargets, checkAccess: () => void, signal: AbortSignal);
    private get expiresAt();
    private check;
    wait(): Promise<RouteChoice | undefined>;
    close(): void;
    current(sourceMessageId: string): {
        intentId?: undefined;
        readonly revision?: undefined;
        expiresAt?: undefined;
    } | {
        intentId: `${string}-${string}-${string}-${string}-${string}`;
        revision: number;
        expiresAt: number;
    };
    list({ cursor, limit }: BotRouteListArgs): import("@dsh-mobile/protocol").BotRouteListResponse;
    select(args: BotRouteSelectArgs): Promise<BotRouteSelectResponse>;
    private verifySelection;
}
