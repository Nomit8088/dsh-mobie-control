import type { DatabaseSync } from "node:sqlite";
import { type BotKnowledgeConfirmResponse, type BotKnowledgePreviewResponse, type KnowledgeHostRequest, type KnowledgeHostReply } from "@dsh-mobile/protocol";
import type { NotionPreviewSlot } from "./knowledge-notion.ts";
import type { KnowledgeBinding } from "./knowledge-scope.ts";
export interface KnowledgeHosts {
    list(): readonly {
        hostId: string;
        label: string;
        revision: string;
    }[];
    call(hostId: string, request: KnowledgeHostRequest, signal: AbortSignal, check: () => void): Promise<KnowledgeHostReply>;
}
type Receipt = BotKnowledgeConfirmResponse;
export type KnowledgeDraft = {
    preview: BotKnowledgePreviewResponse;
    accountId: string;
    botId: string;
    grant: string;
    turn: string;
    settings: number;
    hostRevision?: string;
    notion?: NotionPreviewSlot;
};
/** Drafts (including the exact proposed text) are deliberately volatile. Consume before external
 * I/O, and keep only a minimal receipt. A crash may leave an unknown outcome, never a retry. */
export declare class KnowledgeOperations {
    #private;
    private readonly db;
    private readonly now;
    constructor(db: DatabaseSync, now: () => number);
    stage(draft: KnowledgeDraft): BotKnowledgePreviewResponse;
    receipt(binding: KnowledgeBinding, threadId: string, previewId: string): Receipt | undefined;
    confirm(binding: KnowledgeBinding, threadId: string, previewId: string, approve: boolean, grant: {
        key: string;
        turn: string;
    }, write: (draft: KnowledgeDraft) => Promise<Receipt>): Promise<Receipt>;
    event(binding: KnowledgeBinding, state: string, commit?: string): void;
    events(binding: KnowledgeBinding): {
        commit?: string | undefined;
        at: number;
        state: string;
    }[];
    invalidate(target?: Pick<KnowledgeBinding, 'accountId' | 'botId' | 'libraryId'>): void;
    purge(botId: string | null, accountId: string): void;
}
export {};
