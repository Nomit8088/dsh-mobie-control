import type { DatabaseSync } from "node:sqlite";
import { type BotSpaceSourceRef, type BotSpaceTargetRef, type BotSpaceTransferDecision, type BotSpaceTransferPreview, type BotSpaceTransferState } from "@dsh-mobile/protocol";
import { type BotSpaceRouter, type SpaceActor } from "./space-scope.ts";
import type { BotThreadStore } from "./thread-store.ts";
/**
 * P7 confirmed cross-space transfer (design 09 场景二). Only a minimal, redacted candidate built on
 * the node from explicitly selected source messages may leave a space, and only after the owner
 * approves the exact preview. The approved reference is single use and lets a writer send exactly
 * the previewed title and text to the bound target root, never full source text or attachments.
 */
export declare const SPACE_TRANSFER_DEFAULT_TTL_MS: number;
export declare const SPACE_TRANSFER_MIN_TTL_MS = 60000;
export declare const SPACE_TRANSFER_MAX_TTL_MS: number;
/**
 * Removes content that should not move between spaces: code, links, e-mail, phone numbers, network
 * addresses, host names, paths, secrets, SQL and internal identifiers. Before any pattern runs the
 * input is NFKC-normalized and stripped of hidden characters (see `HIDDEN`) and of combining marks
 * stacked on ASCII, and ideographic full stops between ASCII letters or digits become `.`, so hidden
 * or look-alike characters cannot split a token. The result is the exact preview text the owner
 * approves. Over-redaction is accepted; this is best effort and the owner's review of the preview
 * is the actual gate.
 */
export declare function redactTransferText(value: string): string;
/**
 * Wire states plus the node-internal `consuming`: an approved reference was claimed by one writer
 * that has not yet passed its final check. Nothing has been sent upstream in `consuming`.
 */
type StoredState = BotSpaceTransferState | "consuming";
export interface SpaceTransferRecord {
    readonly transferId: string;
    readonly platformId: string;
    readonly nodeId: string;
    readonly accountId: string;
    readonly botId: string;
    readonly displayThreadId: string;
    readonly fromSpaceId: string;
    readonly toSpaceId: string;
    readonly targetRef: BotSpaceTargetRef;
    readonly sourceMessageIds: readonly string[];
    /** Empty once the transfer reaches a terminal state. */
    readonly title: string;
    readonly text: string;
    readonly digest: string;
    readonly state: StoredState;
    readonly approvedRef: string | null;
    readonly targetPageId: string | null;
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly decidedAt: number | null;
}
/** `space_transfers` in `ledger.sqlite`. Holds message IDs and the preview only, never full source text. */
export declare class BotSpaceTransferStore {
    #private;
    constructor(db: DatabaseSync);
    insert(row: Omit<SpaceTransferRecord, "state" | "approvedRef" | "targetPageId" | "decidedAt">): void;
    get(transferId: string): SpaceTransferRecord | null;
    byApprovedRef(approvedRef: string): SpaceTransferRecord | null;
    /**
     * Atomic compare-and-set. Returns false when another caller already moved the row. Terminal
     * states drop the preview text so nothing transferable stays behind.
     */
    transition(transferId: string, from: StoredState, to: StoredState, now: number, patch?: {
        approvedRef?: string;
        targetPageId?: string;
    }): boolean;
    /**
     * Moves every live (`pending`, `approved`, `consuming`) row past its deadline to `expired` and
     * drops its preview text. Returns the number of rows swept.
     */
    sweepExpired(now: number): number;
    forgetThread(botId: string, accountId: string, threadId: string): void;
    purge(botId: string | null, accountId: string): void;
}
export interface SpaceTransferTarget {
    readonly platformId: string;
    readonly nodeId: string;
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly libraryId: string;
}
/** What a writer receives: exactly the approved preview and its bound target. */
export interface SpaceTransferDraft {
    readonly transferId: string;
    readonly toSpaceId: string;
    readonly libraryId: string;
    readonly rootRef: string;
    readonly title: string;
    readonly text: string;
}
/**
 * Writes the draft to the target and returns the created page. `check` re-validates the transfer
 * against live policy and target state and marks the commit point: call it immediately before the
 * upstream write. A writer that fails before `check()` passes leaves the transfer `invalidated`;
 * after it passes, a failure leaves it `unknown` and it is never offered again.
 */
export type SpaceTransferWriter = (draft: SpaceTransferDraft, check: () => void) => Promise<{
    readonly pageId: string;
}>;
export interface BotSpaceTransfersOptions {
    readonly store: BotSpaceTransferStore;
    readonly router: BotSpaceRouter;
    readonly threads: Pick<BotThreadStore, "getIndexedMessage">;
    /**
     * Trusted, live root pages currently selected for a target library (node connection state), or
     * `undefined` when the library is disconnected. Never from tool arguments or the App.
     */
    readonly targetRoots: (target: SpaceTransferTarget) => readonly string[] | undefined;
    readonly now?: () => number;
    readonly ttlMs?: number;
}
export interface SpaceTransferPrepareInput {
    readonly sourceRefs: readonly BotSpaceSourceRef[];
    readonly toSpaceId: string;
    readonly targetRef: BotSpaceTargetRef;
    readonly title?: string;
}
export interface SpaceTransferPrepareResult {
    readonly transferId: string;
    readonly preview: BotSpaceTransferPreview;
    readonly digest: string;
    readonly expiresAt: number;
}
export declare class BotSpaceTransfers {
    #private;
    constructor(options: BotSpaceTransfersOptions);
    get store(): BotSpaceTransferStore;
    /**
     * Builds the minimal redacted candidate. Denied with no preview and no stored row unless the live
     * owner may use both spaces, the source allows egress and the target root is currently bound.
     */
    prepare(current: SpaceActor, input: SpaceTransferPrepareInput): SpaceTransferPrepareResult;
    /**
     * Single-use owner decision. Approve re-validates digest, expiry, target root and every
     * authorizing revision, then moves `pending → approved` atomically and returns `approvedRef`.
     * Reject and cancel never yield a reference.
     */
    confirm(current: SpaceActor, input: {
        readonly transferId: string;
        readonly digest: string;
        readonly decision: BotSpaceTransferDecision;
    }): {
        state: BotSpaceTransferState;
        approvedRef?: string;
    };
    /**
     * Consumes an approved reference exactly once. The reference is claimed (`approved → consuming`)
     * before the writer runs. The writer's `check()` is the commit point: it re-validates and moves
     * the row to `unknown`, after which a crash or lost reply is never retried; a verified result
     * ends in `written`. Any failure before the commit point ends in `invalidated` (or `expired`)
     * because nothing was sent upstream; a writer that returns without a successful `check()` is
     * refused the same way. Only a recorded `unknown → written` transition reports `written`. The
     * writer receives only the previewed title and text.
     */
    consume(current: SpaceActor, approvedRef: string, write: SpaceTransferWriter): Promise<{
        state: "written";
        pageId: string;
    }>;
}
export {};
