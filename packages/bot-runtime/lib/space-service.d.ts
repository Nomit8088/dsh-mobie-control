import type { DatabaseSync } from "node:sqlite";
import { type BotSpaceConfigureResponse, type BotSpaceListResponse, type BotSpaceMemoryClassifyResponse, type BotSpaceMemoryDeleteResponse, type BotSpaceMemoryListResponse, type BotSpaceMemoryUndoResponse, type BotSpaceResolveResponse, type BotSpaceRpcMethod, type BotSpaceTransferConfirmResponse, type BotSpaceTransferPrepareResponse } from "@dsh-mobile/protocol";
import { type BotSpaceRouter, type SpaceActor } from "./space-scope.ts";
import type { BotSpaceTransfers, SpaceTransferWriter } from "./space-transfer.ts";
import type { BotSpaceMemory } from "./space-memory.ts";
import type { LegacyMemoryPreviewItem } from "./space-migration.ts";
/** Owner aliases for spaces, `space_labels` in `ledger.sqlite`. */
export declare class BotSpaceLabels {
    #private;
    constructor(db: DatabaseSync, now?: () => number);
    get(accountId: string, botId: string, spaceId: string): {
        label: string;
        revision: number;
    } | null;
    /** Compare-and-set on the label revision (`0` = never set). Returns the new revision or `null` on conflict. */
    set(accountId: string, botId: string, spaceId: string, label: string, expectedRevision: number): number | null;
    purge(botId: string | null, accountId: string): void;
}
/** Structural view of `BotSpaceMigration` so this facade does not depend on its module. */
export interface SpaceMemoryClassifier {
    classify(current: SpaceActor, input: {
        readonly batchId: string;
        readonly memoryIds: readonly string[];
        readonly targetLevel: "global" | "space";
        readonly spaceId?: string;
        readonly explicitSourceId?: string;
    }): {
        revision: number;
        changed: number;
    } | Promise<{
        revision: number;
        changed: number;
    }>;
    /** Owner-only display list of unclassified legacy items; never passed to a model. */
    preview?(current: SpaceActor, options: {
        readonly limit?: number;
        readonly offset?: number;
    }): {
        readonly items: readonly LegacyMemoryPreviewItem[];
        readonly total: number;
    };
    undo?(current: SpaceActor, input: {
        readonly batchId: string;
    }): {
        revision: number;
        changed: number;
    };
}
export interface BotSpaceServiceOptions {
    readonly router: BotSpaceRouter;
    readonly labels: BotSpaceLabels;
    readonly transfers: BotSpaceTransfers;
    readonly migration?: SpaceMemoryClassifier;
    /** Target writer for approved transfers, e.g. the personal Notion connection of the target space. */
    readonly writer?: SpaceTransferWriter;
    /** Space and global memories for owner management (`bot/space/memory/list|delete`). */
    readonly memory?: BotSpaceMemory;
}
export declare class BotSpaceService {
    #private;
    constructor(options: BotSpaceServiceOptions);
    /** Dispatches one `bot/space/*` call. Errors are always `BotError` with existing codes. */
    handle(method: BotSpaceRpcMethod, current: SpaceActor, args: unknown): Promise<unknown>;
    list(current: SpaceActor, raw: unknown): BotSpaceListResponse;
    configure(current: SpaceActor, raw: unknown): BotSpaceConfigureResponse;
    resolve(current: SpaceActor, raw: unknown): BotSpaceResolveResponse;
    prepareTransfer(current: SpaceActor, raw: unknown): BotSpaceTransferPrepareResponse;
    confirmTransfer(current: SpaceActor, raw: unknown): BotSpaceTransferConfirmResponse;
    /**
     * Wire form of `bot/space/transfer/confirm`: with a configured writer an approval is written in the
     * same request, exactly once, and reported as `written` (verified) or `unknown` (upstream outcome
     * cannot be known; never offered again). Without a writer the single-use `approvedRef` is returned.
     */
    confirmAndWrite(current: SpaceActor, raw: unknown): Promise<BotSpaceTransferConfirmResponse>;
    /** Node-internal follow-up: writes an approved transfer once through the configured target writer. */
    writeApproved(current: SpaceActor, approvedRef: string): Promise<{
        state: "written";
        pageId: string;
    }>;
    classifyMemory(current: SpaceActor, raw: unknown): Promise<BotSpaceMemoryClassifyResponse>;
    listMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryListResponse;
    undoMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryUndoResponse;
    deleteMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryDeleteResponse;
}
