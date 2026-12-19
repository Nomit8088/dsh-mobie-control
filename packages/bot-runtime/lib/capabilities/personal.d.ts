import { type BotDshDispatchReceipt } from '@dsh-mobile/protocol';
import type { BotLedger } from '../ledger.ts';
import type { BotSessionActor } from '../admission.ts';
import { type BotDshDispatch } from '../dsh-dispatch.ts';
import type { ExecutionOption, ExecutionTargets } from '../execution-target.ts';
type Route = {
    action: 'route';
    targetRef: string;
};
type PersonalGate = {
    verify(ref: string): Promise<ExecutionOption>;
    needsApproval(): boolean;
    before(args: Route): Promise<void>;
    claim(args: Route, callId?: string): void;
};
export declare function personalTool(service: BotDshDispatch, actor: BotSessionActor, signal: AbortSignal, original: {
    text: string;
    turnId: string;
    ledger: BotLedger;
}, receipt: (r: BotDshDispatchReceipt) => void, targets?: ExecutionTargets, gate?: PersonalGate, checkTurn?: () => void): import("@mastra/core/tools").Tool<{
    action: "inspect";
    hostId: string;
} | {
    action: "sessions";
    hostId: string;
    workspaceId: string;
} | {
    action: "workspace";
    hostId: string;
    mode: "create" | "register" | "worktree";
    name: string;
    workspaceId?: string | undefined;
} | {
    action: "route";
    hostId: string;
    workspaceId: string;
    choice: "explicit_new" | "only_match" | "explicit_session" | "new_task";
    sessionId?: string | undefined;
} | {
    action: "route";
    targetRef: string;
}, unknown, unknown, unknown, import("@mastra/core/tools").ToolExecutionContext<unknown, unknown, unknown>, "bot_dsh_personal", unknown>;
export {};
