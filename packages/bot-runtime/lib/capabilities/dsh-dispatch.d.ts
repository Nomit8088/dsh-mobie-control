import { z } from "zod";
import { type BotDshDispatchReceipt } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "../admission.ts";
import { type BotDshDispatch } from "../dsh-dispatch.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotToolMap } from "./registry.ts";
import { type ExecutionTargets } from "../execution-target.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import type { PendingAction } from "../pending-action.ts";
export declare const isDshWriteTool: (tool: string) => tool is "bot_dsh_dispatch" | "bot_dsh_personal" | "bot_dsh_stop";
export declare function getDshActionBranches(schema: z.ZodType): readonly z.ZodObject[];
/**
 * Compiles per-action strict object branches into a single flat `z.strictObject` for compact
 * JSON Schema serialization, while preserving 100% of the strict per-action validation via
 * `superRefine` and keeping the original branches addressable for `ActionTools.addDshTool`.
 */
export declare function flattenDshActionBranches(branches: readonly z.ZodObject[], extraRefine?: {
    readonly check: (value: any) => boolean;
    readonly message: string;
}): z.ZodType;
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
    onPreflight?: Parameters<BotDshDispatch["read"]>[6];
    onRead?: () => void;
    targets?: ExecutionTargets;
    superseded?: BotDshDispatchReceipt;
    aggregate?: boolean;
    detachable?: boolean;
    checkTurn?: () => void;
    routeChoice?: BotSendTurnInput["routeChoice"];
    presentDispatchSheet?: BotSendTurnInput["presentDispatchSheet"];
    trackDispatch?: BotSendTurnInput["trackDispatch"];
    onStopAccepted?: (message: string) => void;
    stopText?: string;
    checkDispatch?: (target?: {
        hostId: string;
        workspaceId?: string;
        sessionId?: string;
    }) => void;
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
