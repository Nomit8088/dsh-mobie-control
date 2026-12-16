export interface NotionUpstream {
    /** `verifier` is the RFC 7636 code verifier when the node sent an S256 challenge. */
    exchange(code: string, verifier?: string): Promise<{
        token: string;
        expiresAt: number;
    }>;
    revision(token: string): Promise<string>;
    inspect(token: string, id: string): Promise<NotionItem>;
    children(token: string, parentId: string, cursor?: string): Promise<{
        ids: string[];
        nextCursor: string | null;
        truncated: boolean;
    }>;
    create(token: string, draft: Template, revision: string): Promise<{
        id: string;
    }>;
    /**
     * Optional: pages the upstream actually shared with this connection, for root selection only.
     * Every candidate is re-inspected before it is offered; nothing here widens the grant.
     */
    candidates?(token: string, cursor?: string): Promise<{
        ids: string[];
        nextCursor: string | null;
    }>;
}
export interface NotionItem {
    id: string;
    parentId: string | null;
    kind: "page" | "text" | "link" | "attachment" | "synced" | "database";
    readable: boolean;
    writable: boolean;
    truncated: boolean;
    value: string;
}
type Template = {
    parentId: string;
    title: string;
    text: string;
};
type Guard = () => void;
type Preview = {
    previewId: string;
    draft: Template;
    revision: string;
};
/**
 * Shared confirmation slot. A node service keeps one per trusted connection revision so that a
 * preview made in one request can be confirmed (once) in another, by a fresh instance.
 */
export interface NotionPreviewSlot {
    value?: Preview;
    writing?: boolean;
}
/** Persisted connection restored by the node; never from tool arguments or the App. */
export interface NotionRestore {
    readonly token: string;
    readonly expiresAt: number;
    readonly roots: readonly string[];
}
type Options = {
    upstream: NotionUpstream;
    manage: Guard;
    read: Guard;
    write: Guard;
    now?: () => number;
    restore?: NotionRestore;
    previews?: NotionPreviewSlot;
    /** Called once when the upstream rejects the connection itself (401, or 403 on the revision probe). */
    onRevoked?: () => void;
};
/** One instance per trusted binding and revision. Only search, read and preview are model-facing. */
export declare class KnowledgeNotion {
    #private;
    constructor(options: Options);
    get ready(): boolean;
    captureRead(): Guard;
    disconnect(): void;
    beginAuthorization(): string;
    completeAuthorization(state: string, code: string): Promise<void>;
    selectRoots(ids: readonly string[]): Promise<{
        id: string;
        title: string;
    }[]>;
    /** Pages the upstream shares with this connection, re-inspected one by one. Never descends. */
    candidates(cursor?: string): Promise<{
        items: {
            id: string;
            title: string;
        }[];
        nextCursor: string | null;
    }>;
    search(query: string): Promise<{
        id: string;
        title: string;
    }[]>;
    readPage(id: string): Promise<{
        text: string;
        id: string;
        title: string;
    }>;
    previewTemplate(parentId: string, title: string, text: string): Promise<{
        parentId: string;
        title: string;
        text: string;
        previewId: `${string}-${string}-${string}-${string}-${string}`;
    }>;
    cancelTemplate(previewId: string): void;
    /**
     * `commit` runs after every pre-write check and immediately before the upstream create. If it
     * throws, nothing is created; the preview is already consumed either way.
     */
    confirmTemplate(previewId: string, commit?: () => void): Promise<{
        id: string;
        title: string;
    }>;
}
export {};
