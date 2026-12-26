import { type BotComputerSettings, type BotPrivateReview, type BotPrivateTrustArgs, type BotPrivateTrustResult, type BotReviewStage, type BotTurnUsage, type MacBrowserAction } from "@dsh-mobile/protocol";
import { type BrowserReviewOptions } from "../auto-review/index.ts";
import type { BrowserApprovalDetails } from "../capabilities/mac-browser.ts";
import type { ComputerBridgeServer } from "../computer-bridge.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
type Options = Pick<BrowserReviewOptions, "normalizeUsage" | "modelCatalog" | "effectiveModel" | "resolveModel" | "userIntent" | "signal" | "routing" | "bindLocal"> & {
    stage: BotReviewStage;
    settings: BotComputerSettings;
    scope: BotActorScope;
    turnId: string;
    ledger: BotLedger;
    bridge: ComputerBridgeServer;
    now: () => number;
    assertAccess: (model?: string) => void;
};
type Details = NonNullable<ReturnType<BrowserApprovalDetails>>;
/** One original turn, one live daemon connection. No authority is reconstructed from card history. */
export declare class BrowserReviewTurn {
    #private;
    private readonly options;
    constructor(options: Options);
    invalidate(): void;
    beforeAction(input: MacBrowserAction): void;
    private current;
    trust(args: BotPrivateTrustArgs): BotPrivateTrustResult;
    evaluate(details: Details, confirmId: string, forceManual: boolean): Promise<{
        review: BotPrivateReview;
        usage?: BotTurnUsage;
    }>;
}
export {};
