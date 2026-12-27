/** Only the pinned Bridge knows the physical root and its Git credentials. */
export interface KnowledgeHostTarget {
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly libraryId: string;
    readonly remoteHash: string;
    readonly branch: string;
    readonly notesSubdir?: string;
}
export type KnowledgeHostRequest = KnowledgeHostTarget & ({
    readonly action: "status";
} | {
    readonly action: "pull";
    readonly baseVersion: string;
} | {
    readonly action: "prepare" | "confirm" | "receipt";
    readonly operationId: string;
    readonly ref: string;
    readonly text: string;
    readonly baseVersion: string;
});
export type KnowledgeHostReply = {
    readonly state: "clean" | "dirty";
    readonly commit: string;
    readonly remoteCommit?: string;
} | {
    readonly state: "ready" | "pushed" | "pulled";
    readonly commit: string;
    readonly remoteCommit?: never;
} | {
    readonly state: "conflict" | "failed" | "unknown";
    readonly commit?: never;
    readonly remoteCommit?: never;
};
export declare function knowledgeHostLeaseMethod(action: KnowledgeHostRequest["action"]): "dispatch/send" | "dispatch/inspect";
export declare function parseKnowledgeHostRequest(raw: unknown): KnowledgeHostRequest | null;
export declare function parseKnowledgeHostReply(raw: unknown): KnowledgeHostReply | null;
