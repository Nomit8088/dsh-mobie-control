import type { KnowledgeGitOptions } from "./knowledge-git.ts";
type Change = {
    ref: string;
    text: string;
    baseVersion: string;
    previewId: string;
};
type Receipt = {
    state: "pushed" | "conflict" | "unknown" | "failed";
    commit?: string;
};
export declare function isKnowledgeNotePath(ref: string, notesSubdir?: string): boolean;
/** Only for a consumed owner confirmation. Never reuse a reader's checkout or unpublished history. */
export declare function writeKnowledgeNote(options: Omit<KnowledgeGitOptions, "storageKey">, { ref, text, baseVersion, previewId }: Change, signal?: AbortSignal): Promise<Receipt>;
export {};
