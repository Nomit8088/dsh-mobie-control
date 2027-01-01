import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnections } from "./app-connections.ts";
import type { ReplyIssue } from "./reply-action-read.ts";
interface Binding {
    readonly threadId: string;
    readonly turnId: string;
    readonly confirmId: string;
    readonly argsDigest: string;
}
export interface GitLabApprovalContext extends Binding {
    readonly actor: AppConnectorAccess;
    readonly signal: AbortSignal;
    readonly assertAccess: () => void;
    readonly assertReceiptAccess?: () => void;
}
export declare class PrivateGitlab {
    #private;
    private readonly connections;
    constructor(connections: BotAppConnections, key: Uint8Array);
    canSeeInstance(actor: AppConnectorAccess, instanceId: string, revision: number): boolean;
    canSee(actor: AppConnectorAccess, sealed: string, binding?: Pick<Binding, "threadId" | "confirmId">): boolean;
    prepare(ctx: GitLabApprovalContext, args: Record<string, unknown>, expected?: ReplyIssue): Promise<{
        target: string;
        impact: string;
        risk: string;
        sealed: string;
        instanceId: string;
        connectorRevision: number;
        targetRevision: string;
    } | undefined>;
    revise(ctx: GitLabApprovalContext, sealed: string, body: string): {
        argsDigest: string;
        sealed: string;
        details: {
            label: string;
            value: string;
        }[];
    };
    details(ctx: GitLabApprovalContext, sealed: string): {
        label: string;
        value: string;
    }[];
    executeOnce(ctx: GitLabApprovalContext, sealed: string, onStart: () => void, onEvidence: (receipt: string) => void): Promise<"not_executed" | "succeeded" | "unknown" | "failed">;
    inspect(ctx: GitLabApprovalContext, receipt: string): Promise<"succeeded" | "unknown">;
}
export {};
