import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import type { BotToolMap } from "./registry.ts";
export declare function createCliConnectorTools(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly cli: NonNullable<BotSendTurnInput["cli"]>;
    readonly signal: AbortSignal;
    readonly now: () => number;
}): BotToolMap;
