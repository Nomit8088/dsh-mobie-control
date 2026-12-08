import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import type { BotToolMap } from "./registry.ts";
export declare function createMailConnectorTools(params: {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly mail: NonNullable<BotSendTurnInput["mail"]>;
    readonly signal: AbortSignal;
    readonly now: () => number;
    readonly readOnlyOnly?: boolean;
}): BotToolMap;
