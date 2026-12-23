import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnections } from "./app-connections.ts";
/** Only identifiers and revisions are kept alongside the original assistant message. */
export interface ReplyIssue {
    instanceId: string;
    revision: number;
    projectId: number | string;
    projectPath?: string;
    iid: number;
    issueId?: number;
    updatedAt?: string;
    messageDigest?: string;
}
export declare const replyReadLabels: {
    readonly query: "查询需求";
    readonly brief: "查看简报";
    readonly plan: "制定计划";
};
export interface ReplyRead {
    kind: keyof typeof replyReadLabels;
    issue: ReplyIssue;
    operationId: string;
    originRef: string;
}
export declare function replyIssueAvailable(issue: ReplyIssue, connections: BotAppConnections, actor: AppConnectorAccess): boolean;
/** Only a complete, authored request can bind the project, issue and instance. Never fetch the supplied URL. */
export declare function replyIssueRequest(text: string, connections: BotAppConnections, actor: AppConnectorAccess): ReplyIssue | undefined;
export declare function issueRequest({ instanceId, projectId, iid }: ReplyIssue): {
    action: "get_issue";
    instanceId: string;
    projectId: string | number;
    iid: number;
};
export declare function verifiedIssue(target: ReplyIssue, raw: unknown, connections: BotAppConnections, actor: AppConnectorAccess, signal: AbortSignal, assertAccess: () => void): Promise<{
    issue: ReplyIssue;
    item: {
        kind: "project" | "file" | "branch" | "issue" | "tree_entry" | "commit" | "merge_request" | "pipeline" | "job" | "note" | "blob";
        id?: string | number | undefined;
        iid?: number | undefined;
        projectId?: number | undefined;
        title?: string | undefined;
        path?: string | undefined;
        state?: string | undefined;
        excerpt?: string | undefined;
        url?: string | undefined;
        labels?: string[] | undefined;
        ref?: string | undefined;
        sha?: string | undefined;
        size?: number | undefined;
        sourceBranch?: string | undefined;
        targetBranch?: string | undefined;
        updatedAt?: string | undefined;
        contentStatus?: "binary" | "text" | "too_large" | undefined;
        contentTruncated?: boolean | undefined;
        startLine?: number | undefined;
    };
} | undefined>;
export declare function readReplyIssue(kind: ReplyRead["kind"], target: ReplyIssue, connections: BotAppConnections, actor: AppConnectorAccess, signal: AbortSignal, assertAccess: () => void): Promise<{
    issue: ReplyIssue;
    text: string;
}>;
