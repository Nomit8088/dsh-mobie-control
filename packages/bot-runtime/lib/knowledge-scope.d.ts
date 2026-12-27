export type KnowledgeAction = "read" | "sync" | "write" | "manage";
export type KnowledgeProvider = "obsidian" | "notion";
export interface KnowledgeBinding {
    readonly platformId: string;
    readonly nodeId: string;
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly libraryId: string;
    readonly provider: KnowledgeProvider;
    readonly connectionId: string;
    readonly connectionRevision: number;
    readonly policyRevision: number;
    readonly bindingRevision: number;
    readonly enabled: boolean;
    readonly connected: boolean;
    readonly actions: readonly KnowledgeAction[];
}
/** Node-owned lookup for the original turn. Never deserialize this context from tool arguments. */
export type KnowledgeSession = () => {
    readonly threadId: string;
    readonly sessionId: string;
    readonly scopeRevision: number;
    readonly platformId: string;
    readonly nodeId: string;
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly private: boolean;
    readonly owner: boolean;
    readonly capability: boolean;
    readonly connectors: boolean;
    /** Stamped only by the node after negotiating hub access with the private owner. */
    readonly hub?: true;
    readonly intranet?: boolean;
    readonly hostIds?: readonly string[];
    readonly bindings: readonly KnowledgeBinding[];
} | undefined;
export declare function authorizeKnowledge(current: KnowledgeSession, libraryId: string, provider: KnowledgeProvider, action: KnowledgeAction): {
    key: string;
    turn: string;
    check(): void;
};
