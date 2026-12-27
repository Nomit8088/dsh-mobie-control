import { type BotKnowledgeBrowseResponse } from "@dsh-mobile/protocol";
import { type KnowledgeSession } from "./knowledge-scope.ts";
import { KnowledgeGit, type KnowledgeGitOptions } from "./knowledge-git.ts";
type Replica = {
    redact: (value: string) => string;
    git: KnowledgeGit;
    check?: () => void;
    active?: Promise<void>;
    cleanup?: Promise<void>;
    controller: AbortController;
    verified?: {
        commit: string;
        lastSyncedAt: number;
        stale: boolean;
    };
};
type Query = {
    path: string;
} | {
    query: string;
};
type Legacy = {
    protectKnowledgeGit(url: string, ownerAccountId?: string): Promise<void>;
};
/** One registry per node. Only trusted provisioning supplies pinned remotes and credentials. */
export declare class KnowledgeNode {
    #private;
    constructor(legacy: Legacy);
    attach(current: KnowledgeSession, libraryId: string, options: Omit<KnowledgeGitOptions, "storageKey" | "check">, ownerAccountId?: string): Promise<() => Promise<void>>;
    /** Node-internal status by binding key, for owner views. Never exposes paths or content. */
    describe(key: string): {
        attached: boolean;
        verified?: Replica["verified"];
    };
    /** Inspect the pinned branch without fetching, updating the index or advancing lastSyncedAt. */
    remoteHead(current: KnowledgeSession, libraryId: string, signal: AbortSignal): Promise<string>;
    sync(current: KnowledgeSession, libraryId: string): Promise<{
        readonly status: "conflict";
        readonly reason: "local-changes" | "pending-local" | "diverged";
    } | {
        commit: string;
        lastSyncedAt: number;
        stale: boolean;
        status: "synced" | "unchanged";
        reason?: undefined;
    } | {
        readonly commit: string;
        readonly lastSyncedAt: number;
        readonly stale: boolean;
        readonly status: "offline";
        reason?: undefined;
    }>;
    query(current: KnowledgeSession, libraryId: string, request: Query): Promise<{
        commit: string;
        lastSyncedAt: number;
        stale: boolean;
        items: {
            path: string;
            snippet: string;
            line: number;
        }[] | {
            path: string;
            content: string;
            truncated: boolean;
            sizeBytes: number;
            modifiedAt: number;
        }[];
    }>;
    browse(current: KnowledgeSession, libraryId: string, { prefix, cursor }?: {
        prefix?: string;
        cursor?: string;
    }): Promise<BotKnowledgeBrowseResponse>;
    /** Complete restricted tool set for either interactive or scheduled reads. Never merge legacy/MCP tools. */
    tools(current: KnowledgeSession, libraryId: string): {
        knowledge_read?: undefined;
    } | {
        knowledge_read: (request: Query) => Promise<{
            commit: string;
            lastSyncedAt: number;
            stale: boolean;
            items: {
                path: string;
                snippet: string;
                line: number;
            }[] | {
                path: string;
                content: string;
                truncated: boolean;
                sizeBytes: number;
                modifiedAt: number;
            }[];
        }>;
    };
}
export {};
