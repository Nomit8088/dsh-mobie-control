import { type KnowledgeSession } from "./knowledge-scope.ts";
import { type KnowledgeGitOptions } from "./knowledge-git.ts";
type Query = {
    path: string;
} | {
    query: string;
};
/** One registry per node. Only trusted provisioning supplies pinned remotes and credentials. */
export declare class KnowledgeNode {
    #private;
    constructor(legacy: {
        protectKnowledgeGit(url: string): Promise<void>;
    });
    attach(current: KnowledgeSession, libraryId: string, options: Omit<KnowledgeGitOptions, "storageKey" | "check">): Promise<() => Promise<void>>;
    /** Node-internal status by binding key, for owner views. Never exposes paths or content. */
    describe(key: string): {
        attached: boolean;
        verified?: {
            lastSyncedAt: number;
            stale: boolean;
        };
    };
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
