import { type BotDshDispatchReceipt } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "../admission.ts";
import { type BotDshDispatch } from "../dsh-dispatch.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotToolMap } from "./registry.ts";
export declare const isDshWriteTool: (tool: string) => tool is "bot_dsh_dispatch" | "bot_dsh_stop";
export interface DshApprovalDetails {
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
};
