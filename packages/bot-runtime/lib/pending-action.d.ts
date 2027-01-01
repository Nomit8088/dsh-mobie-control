import { type BotDispatchPending, type BotDshDispatchReceipt, type BotTurnUsage } from "@dsh-mobile/protocol";
import { type BotSessionActor } from "./admission.ts";
import type { BotDshDispatch, DshPreparedTarget, DshWriteRequest } from "./dsh-dispatch.ts";
import { type DispatchCatalog } from "./execution-target.ts";
/** Private, authenticated storage only. Only preview and the approval coordinates may leave the node. */
export interface PendingAction extends Omit<BotDispatchPending, "revision"> {
    nodeId: string;
    botId: string;
    accountId: string;
    threadId: string;
    requestId: string;
    sourceMessageId: string;
    sourceMessageRevision?: number;
    text: string;
    createdAt: number;
    title: string;
    summary: string;
    args: Record<string, unknown>;
    binding: Record<string, unknown>;
    target: DshPreparedTarget;
    request: Exclude<DshWriteRequest, {
        action: "stop";
    }>;
    catalog: DispatchCatalog;
    authorization: string;
    settlement: {
        usage?: BotTurnUsage;
        estimatedTokens: number;
    };
}
export declare const digestApproval: (args: unknown, binding?: Record<string, unknown>) => string;
/** The admission actor carries the default topic. Bind the host proof to the verified source topic. */
export declare const dispatchActor: (session: BotSessionActor, threadId: string) => BotSessionActor;
export declare function dispatchAuthorization(session: BotSessionActor, service: BotDshDispatch): string | undefined;
/** Called only by the winner of a durable claim. No model, new message, retry, or alternative route. */
export declare function executePendingAction(action: PendingAction, session: BotSessionActor, service: BotDshDispatch, requestId: string, assertCurrent: () => void, onCreated: (receipt: BotDshDispatchReceipt) => void): Promise<BotDshDispatchReceipt>;
