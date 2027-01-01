import { type BotToolTraceAvailable, type BotToolTraceResult } from "@dsh-mobile/protocol";
/** One instance per authenticated socket. Never attached to the replay buffer or ledger. */
export declare class ToolTraces {
    #private;
    constructor(now: () => number, grant: () => string | undefined);
    private retire;
    clear(threadId?: string): void;
    sweep(): void;
    private check;
    begin(threadId: string, turnId: string): ((id: string, result: BotToolTraceAvailable) => void) | undefined;
    read(threadId: string, turnId: string): BotToolTraceResult;
}
