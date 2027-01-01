import { type BotPrivateChanged, type BotPrivateMethod, type BotPrivateRetryReadArgs } from "@dsh-mobile/protocol";
import { type BotAuthenticatedSession } from "./admission.ts";
import type { PrivateVisibility } from "./private-ledger.ts";
import type { BotWssServerOptions } from "./transport.ts";
import type { CoordService } from "./coord-service.ts";
import type { DispatchConfigService } from "./dispatch-config-service.ts";
import { type StartActionRead } from "./reply-action-service.ts";
import type { WorkSource } from './work-read.ts';
type Session = BotAuthenticatedSession;
interface Peer {
    readonly id: string;
    readonly session: Session | null;
    readonly closedSignal: AbortController;
    readonly closed: boolean;
}
interface Hooks<P extends Peer> {
    coord?: () => CoordService | undefined;
    dispatchConfig?: () => DispatchConfigService | undefined;
    peers: Iterable<P>;
    send: (peer: P, frame: BotPrivateChanged) => boolean | void;
    visible: (session: Session, owner: PrivateVisibility, turnId: string) => boolean;
}
export declare function privateRecordsEnabled({ context, groupScope }: Session): boolean;
export declare function privateApprovalEnabled(session: Session): boolean;
export declare function reviewRoutingEnabled({ context }: Session): boolean;
export declare function replyActionsEnabled(session: Session): boolean;
/** A connection authorizes reads and decisions. Detached notifications have no lease and never authorize execution. */
export declare class PrivateService<P extends Peer> {
    #private;
    private readonly options;
    private readonly hooks;
    constructor(options: BotWssServerOptions, hooks: Hooks<P>);
    private visible;
    /** Only previously approved operations. Do not open a card, reconcile a write or sweep on a query. */
    workSource(session: Session): WorkSource;
    invalidate(owner: {
        botId?: string;
        accountId: string;
        threadId?: string;
    }, taskOnly?: boolean, withdrawn?: ReadonlyMap<string, number>): void;
    rpc(peer: P, session: Session, method: BotPrivateMethod, raw: unknown, retry: (args: BotPrivateRetryReadArgs) => Promise<unknown>, startRead: StartActionRead): Promise<import("@dsh-mobile/protocol").BotPrivateRecordsResult | import("@dsh-mobile/protocol").BotPrivateCardResult | import("@dsh-mobile/protocol").BotPrivateLookupResult | import("@dsh-mobile/protocol").BotActionListResult | import("@dsh-mobile/protocol").BotActionResult | import("@dsh-mobile/protocol").BotPrivateTrustResult | import("@dsh-mobile/protocol").BotPrivateDecideResult | import("@dsh-mobile/protocol").BotPrivateRetryReadResult>;
    /** Recheck the stored connector and grant without the originating phone. No network or write tool here. */
    private canNotify;
    private mayWithdraw;
    private broadcast;
    get hasActiveWork(): boolean;
    tick(): void;
    close(): Promise<void>;
}
export {};
