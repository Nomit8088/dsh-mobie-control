import { type BotActionInvokeArgs, type BotActionListArgs, type BotActionResult, type BotPrivateLookupArgs, type BotActionListResult, type BotPrivateLookupResult } from "@dsh-mobile/protocol";
import { type BotAuthenticatedSession } from "./admission.ts";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { CoordService } from "./coord-service.ts";
import type { DispatchConfigService } from "./dispatch-config-service.ts";
import type { BotAccessRequirement, PrivateContext } from "./engine/types.ts";
import type { ReplyCandidate } from "./reply-action-ledger.ts";
import { type ReplyRead } from "./reply-action-read.ts";
import type { BotWssServerOptions } from "./transport.ts";
export type StartActionRead = (requestId: string, turnId: string, action: ReplyRead) => Promise<void>;
type Args = BotActionListArgs | BotActionInvokeArgs | Extract<BotPrivateLookupArgs, {
    namespace: "action";
}>;
type Context = PrivateContext & {
    actor: AppConnectorAccess;
    assertAccess: (require?: BotAccessRequirement) => number;
    connectionId: string;
    subject: string;
    approval: boolean;
    coord?: CoordService;
    dispatchConfig?: DispatchConfigService;
    visible: (turnId: string, confirmId?: string) => boolean;
    startRead: StartActionRead;
    consumed: () => void;
    withdrawn: (revisions: ReadonlyMap<string, number>) => void;
    now: () => number;
};
type Offer = ReplyCandidate & {
    ref: string;
};
/** Only the server's supported handlers can issue an action. A task has one destination even when stale. */
export declare function rankOffers(offers: Offer[]): Offer[];
export declare function actionRpc(options: BotWssServerOptions, session: BotAuthenticatedSession, args: Args, ctx: Context): Promise<BotActionListResult | BotActionResult | BotPrivateLookupResult>;
export {};
