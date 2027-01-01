import { type BotCTeamConnectionRequest, type BotCTeamConnectionResponse, type BotGitLabConnectionRequest, type BotGitLabConnectionResponse, type BotGitLabProjectScope, type BotObsidianConnection, type BotObsidianConnectionRequest, type BotObsidianConnectionResponse } from "@dsh-mobile/protocol";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnector, BotAppConnectionStore, ConnectorCleanupTarget } from "./app-connection-store.ts";
import { type BotRuntimeConfig } from "./config.ts";
import { type ConnectorNetworkOptions } from "./connector-http.ts";
import type { BotConnectorStatusItem } from "./connector-status.ts";
import { type BotCTeamAction } from "./cteam-api.ts";
import { type BotGitLabAction, type GitLabIssueComment, type GitLabIssueTarget, type GitLabSession } from "./gitlab-api.ts";
import { ObsidianVault } from "./obsidian-vault.ts";
import type { BotSkillStore } from "./skill-store.ts";
interface StoredConnection {
    readonly accountEpoch: number;
    readonly nodeEpoch: number;
    readonly token: string;
    readonly generation?: string;
    readonly intranet: boolean;
}
type StoredObsidian = StoredConnection & Pick<BotObsidianConnection, "remoteUrl" | "branch" | "notesSubdir" | "skillsSubdir" | "writePolicy">;
type KnowledgeGitGuard = (scope: {
    platformId: string;
    nodeId: string;
    accountId: string;
}, remoteUrl: string) => boolean;
type ObsidianRead = {
    readonly action: "list_tree" | "recent";
    readonly prefix?: string;
    readonly limit?: number;
} | {
    readonly action: "search";
    readonly query: string;
    readonly prefix?: string;
    readonly limit?: number;
} | {
    readonly action: "read";
    readonly paths: readonly string[];
};
type ObsidianWrite = {
    readonly action: "create_note" | "append_note" | "update_note";
    readonly path: string;
    readonly content: string;
};
export declare function repositoryKey(url: string): string;
export declare class BotAppConnections {
    #private;
    private readonly config;
    private readonly store;
    private readonly skills;
    private readonly maxPrivateSkills;
    constructor(config: BotRuntimeConfig, store: BotAppConnectionStore, skills: BotSkillStore, maxPrivateSkills: number, key: Uint8Array, network?: Pick<ConnectorNetworkOptions, "resolve" | "dial"> & {
        readonly obsidianVault?: ObsidianVault;
    });
    configured(kind: BotAppConnector): boolean;
    private check;
    private load;
    private save;
    private isIntranet;
    private available;
    private stamp;
    private run;
    private request;
    private requireRevision;
    gitlab(actor: AppConnectorAccess, args: BotGitLabConnectionRequest, outer?: AbortSignal): Promise<BotGitLabConnectionResponse>;
    cteam(actor: AppConnectorAccess, args: BotCTeamConnectionRequest, outer?: AbortSignal): Promise<BotCTeamConnectionResponse>;
    listGitlabForTools(actor: AppConnectorAccess): {
        revision: number;
        instances: {
            instanceId: string;
            alias: string | null;
            host: string;
        }[];
    };
    /** Local disambiguation only. A named but unavailable instance must not route to another one. */
    gitlabNamesForSelection(actor: AppConnectorAccess): {
        instanceId: string;
        alias: string | null;
    }[];
    gitlabReadScope(actor: AppConnectorAccess, instanceId: string, revision: number): BotGitLabProjectScope | undefined;
    /** Resolve a pasted issue link locally against a unique authorized base, including its port and subpath. */
    resolveGitlabIssueLink(actor: AppConnectorAccess, projectUrl: string): {
        instanceId: string;
        revision: number;
        projectId: string;
    } | undefined;
    /** Scope evidence reads and writes to one authorized instance. No credential or raw response escapes. */
    private gitlabSession;
    verifyGitlabProject(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal, assertAccess: () => void, id: number, path: string): Promise<boolean>;
    /** Internal readers may only fetch this immutable project ID or its approved open defect list. */
    readScopedGitlab<T>(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal, assertAccess: () => void, work: (session: GitLabSession, scope: BotGitLabProjectScope) => Promise<T>): Promise<T>;
    gitlabComments(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal, assertAccess: () => void): {
        snapshot: (action: GitLabIssueComment, requireCommentAccess?: boolean) => Promise<{
            projectId: number;
            path: string;
            visibility: string;
            issues: string;
            issueId: number;
            iid: number;
            confidential: boolean;
            updatedAt: string;
            authorId: number;
        }>;
        post: (target: GitLabIssueTarget, body: string, consume: () => void) => Promise<string | number | undefined>;
        inspect: (target: GitLabIssueTarget, noteId: number, digest: string) => Promise<boolean>;
    };
    useGitlab(actor: AppConnectorAccess, action: BotGitLabAction, signal: AbortSignal, approval?: {
        revision: number;
    }): Promise<{
        action: string;
        items: {
            kind: "project" | "file" | "commit" | "branch" | "merge_request" | "issue" | "tree_entry" | "pipeline" | "job" | "note" | "blob";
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
        }[];
        truncated: boolean;
        nextPage?: number | undefined;
    }>;
    useCteam(actor: AppConnectorAccess, action: BotCTeamAction, signal: AbortSignal): Promise<{
        action: "search_work_items" | "get_work_item_detail" | "lookup_by_code";
        items: {
            uuid: string;
            code: string;
            title?: string | undefined;
            status?: string | undefined;
            excerpt?: string | undefined;
        }[];
        truncated: boolean;
    }>;
    setKnowledgeGitGuard(guard: KnowledgeGitGuard): void;
    /** An owner-supplied URL must never evict a legacy checkout, including an unfinished first clone. */
    assertKnowledgeGitAvailable(remoteUrl: string, accountId: string): void;
    /** Only an operator-configured repository can quarantine a legacy connection. */
    protectKnowledgeGit(remoteUrl: string, ownerAccountId?: string): Promise<void>;
    private quarantineVault;
    private serialized;
    private gitRemote;
    private syncSkills;
    private refreshVault;
    obsidian(actor: AppConnectorAccess, args: BotObsidianConnectionRequest, outer?: AbortSignal): Promise<BotObsidianConnectionResponse>;
    obsidianForTools(actor: AppConnectorAccess): {
        revision: number;
        value: StoredObsidian;
    } | null;
    readVault(actor: AppConnectorAccess, args: ObsidianRead, signal: AbortSignal, expectedRevision: number): Promise<{
        entries: import("./obsidian-vault.ts").ObsidianVaultEntry[];
        sync: "conflict" | "pending" | "pushed" | "synced" | "unchanged";
        notes?: undefined;
    } | {
        entries: {
            snippet: string;
            path: string;
            line: number;
        }[];
        sync: "conflict" | "pending" | "pushed" | "synced" | "unchanged";
        notes?: undefined;
    } | {
        notes: {
            content: string;
            truncated: boolean;
            path: string;
            sizeBytes: number;
            modifiedAt: number;
        }[];
        sync: "conflict" | "pending" | "pushed" | "synced" | "unchanged";
        entries?: undefined;
    }>;
    writeVault(actor: AppConnectorAccess, args: ObsidianWrite, revision: number, approvalRequired: boolean, signal: AbortSignal): Promise<import("./obsidian-vault.ts").ObsidianVaultReceipt>;
    turnVersion(actor: AppConnectorAccess, kinds?: readonly BotAppConnector[]): string;
    private connectionState;
    status(actor: AppConnectorAccess, kind: BotAppConnector): BotConnectorStatusItem | undefined;
    private eraseVault;
    drainCleanups(): Promise<void>;
    revoke(accountId: string, target: ConnectorCleanupTarget): Promise<void>;
    get hasActiveWork(): boolean;
    close(): Promise<void>;
}
export {};
