import type { BotLocalReviewState, BotNodePolicySnapshot } from "@dsh-mobile/protocol";
import type { BotAdmissionController } from "./admission.ts";
import type { LocalReviewClient, LocalReviewHandle } from "./local-review/index.ts";
/** A healthy local service cannot authorize its own use or renew a control lease. */
export declare class LocalReviewAccess {
    private readonly admission;
    private readonly synchronized;
    private readonly client?;
    constructor(admission: Pick<BotAdmissionController, "loadFreshPolicy" | "autoReviewStage">, synchronized: (policy: BotNodePolicySnapshot) => boolean, client?: Pick<LocalReviewClient, "ready" | "bind"> | undefined);
    private resolve;
    state(accountId: string): BotLocalReviewState;
    bind(accountId: string, effectiveModel: string): (LocalReviewHandle & {
        revision: number;
    }) | undefined;
}
