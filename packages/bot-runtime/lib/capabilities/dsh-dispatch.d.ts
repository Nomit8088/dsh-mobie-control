import { type BotDshDispatchReceipt } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "../admission.ts";
import { type BotDshDispatch } from "../dsh-dispatch.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotToolMap } from "./registry.ts";
import { type ExecutionTargets } from "../execution-target.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import type { PendingAction } from "../pending-action.ts";
export declare const isDshWriteTool: (tool: string) => tool is "bot_dsh_dispatch" | "bot_dsh_stop" | "bot_dsh_personal";
export interface DshApprovalDetails {
    readonly changed?: AbortSignal;
    readonly assertCurrent?: () => void;
    readonly binding: Record<string, unknown>;
    readonly preview: Record<string, unknown>;
    readonly title: string;
    readonly summary: string;
}
/** Call only for an authenticated interactive turn, never from the scheduler. */
export declare function createDshDispatchTools(options: {
    service: BotDshDispatch;
    session: BotSessionActor;
    signal: AbortSignal;
    hosts?: ReadonlySet<string>;
    targets?: ExecutionTargets;
    aggregate?: boolean;
    detachable?: boolean;
    checkTurn?: () => void;
    routeChoice?: BotSendTurnInput["routeChoice"];
    presentDispatchSheet?: BotSendTurnInput["presentDispatchSheet"];
    trackDispatch?: BotSendTurnInput["trackDispatch"];
    consumeApproval: (tool: string, callId: string | undefined, args: unknown, binding: Record<string, unknown>) => void;
    original?: {
        ledger: BotLedger;
        turnId: string;
        text: string;
    };
    onReceipt: (receipt: BotDshDispatchReceipt) => void;
}): {
    tools: BotToolMap;
    approvalDetails: (tool: string, args: unknown) => DshApprovalDetails | undefined;
    pendingDispatch: (args: unknown) => Pick<PendingAction, "target" | "request" | "catalog"> | undefined;
    releaseDispatch: (args: unknown) => void;
    reselect: (tool: string) => string | undefined;
};
