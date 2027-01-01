import { lstat } from "node:fs/promises";
import { type BotAttachmentAbortArgs, type BotAttachmentBeginArgs, type BotAttachmentChunkArgs, type BotAttachmentCommitArgs, type BotAttachmentRef, type BotDeliverableChunk, type BotDeliverableReadArgs, type BotDeliverableSummary } from "@dsh-mobile/protocol";
export interface BotSandboxScope {
    readonly botId: string;
    readonly accountId: string;
}
export interface BotSandboxLimits {
    readonly maxAttachmentBytes: number;
    readonly maxUserSandboxBytes: number;
    readonly stagingTtlMs: number;
    readonly maxAttachmentChunkBytes: number;
    readonly maxDeliverableChunkBytes: number;
    readonly allowedMimeTypes: readonly string[];
}
export declare const DEFAULT_BOT_SANDBOX_LIMITS: BotSandboxLimits;
export declare function sanitizeFileName(raw: string): string;
/**
 * Walks segment-by-segment from `rootReal` using `lstat` on every component to
 * reject symbolic links (both intermediate directories and leaf entries) and
 * confirms `realpath` containment. Mirrors `packages/dsh-mobile-bridge/src/workspace-review.ts`.
 */
export declare function resolveConfinedSandboxPath(rootReal: string, relPath: string, options?: {
    allowEmpty?: boolean;
    allowMissingLeaf?: boolean;
}): Promise<{
    absPath: string;
    stats: Awaited<ReturnType<typeof lstat>> | null;
}>;
/**
 * Per-(botId, accountId) isolated filesystem sandbox under:
 *   `<dataDir>/bots/<botId>/users/<accountId>/{staging,attachments,deliverables,downloads}`
 */
export declare class BotSandboxFs {
    #private;
    constructor(dataDir: string, limits?: Partial<BotSandboxLimits>);
    get limits(): BotSandboxLimits;
    private stagingKey;
    ensureUserRoot(scope: BotSandboxScope): Promise<string>;
    /**
     * Computes total regular-file bytes inside a user's artifact sandbox directories
     * (`staging`, `attachments`, `deliverables`, `downloads`) without following any symlinks.
     * Excludes Chromium's `browser-profile/` cache directory so browser metadata does not
     * skew attachment/download storage quotas (while `purgeUserData` still wipes everything).
     */
    getUserUsageBytes(scope: BotSandboxScope): Promise<number>;
    /**
     * Confines and creates (if missing) a direct subdirectory under the user's sandbox root,
     * validating via `resolveConfinedSandboxPath` to reject any symlink or traversal escape.
     */
    ensureConfinedSubdir(scope: BotSandboxScope, relDir: string): Promise<string>;
    /**
     * Confines and creates an account-level subdirectory under `<dataDir>/accounts/<accountId>/<relDir>`,
     * kept outside every Bot's artifact directories (`bots/<botId>/users/<accountId>/`).
     */
    ensureAccountConfinedSubdir(accountId: string, relDir: string): Promise<string>;
    /**
     * Reads a file relative to the user's sandbox root using segment-by-segment `lstat` +
     * `realpath` containment + `O_NOFOLLOW` + `fstat`. Rejects traversal & symlink escapes.
     */
    readConfinedUserFile(scope: BotSandboxScope, relPath: string, maxBytes?: number): Promise<Buffer>;
    cleanupExpiredStaging(now?: number): Promise<number>;
    beginAttachmentUpload(scope: BotSandboxScope, args: BotAttachmentBeginArgs, now?: number): Promise<{
        uploadId: string;
        expiresAt: number;
        maxChunkBytes: number;
    }>;
    appendAttachmentChunk(scope: BotSandboxScope, args: BotAttachmentChunkArgs, now?: number): Promise<{
        uploadId: string;
        nextSeq: number;
        receivedBytes: number;
    }>;
    commitAttachmentUpload(scope: BotSandboxScope, args: BotAttachmentCommitArgs, now?: number): Promise<BotAttachmentRef>;
    abortAttachmentUpload(scope: BotSandboxScope, args: BotAttachmentAbortArgs): Promise<void>;
    readAttachment(scope: BotSandboxScope, attachmentId: string): Promise<{
        ref: BotAttachmentRef;
        data: Buffer;
    }>;
    /** Only a file created by this execution can back its result, even for concurrent calls in one turn. */
    captureDeliverable<T>(scope: BotSandboxScope, execute: () => T): Promise<{
        result: Awaited<T>;
        file?: BotDeliverableSummary;
        relPath?: string;
    }>;
    /** Work inspections never create directories or accept a path from the metadata or client. */
    readVerifiedDeliverable(scope: BotSandboxScope, file: BotDeliverableSummary, download: boolean): Promise<Buffer>;
    registerDeliverable(scope: BotSandboxScope, input: {
        fileName: string;
        mimeType: string;
        data: Uint8Array | Buffer;
        now?: number;
    }): Promise<BotDeliverableSummary>;
    /**
     * Writes a controlled browser download directly into `bots/<botId>/users/<accountId>/downloads/`
     * with strict filename sanitization, MIME whitelist, single-file size cap, and sandbox total
     * quota enforcement, and registers deliverable metadata for authenticated `bot/deliverable/read`.
     */
    registerDownloadDeliverable(scope: BotSandboxScope, input: {
        fileName: string;
        mimeType: string;
        data: Uint8Array | Buffer;
        maxBytes?: number;
        allowedMimeTypes?: readonly string[];
        now?: number;
    }): Promise<{
        summary: BotDeliverableSummary;
        savedRelPath: string;
    }>;
    getDeliverableSummary(scope: BotSandboxScope, deliverableId: string): Promise<BotDeliverableSummary | null>;
    readDeliverableChunk(scope: BotSandboxScope, args: BotDeliverableReadArgs): Promise<BotDeliverableChunk>;
    /**
     * Securely removes all sandbox directories and staging uploads for `(botId, accountId)`.
     * Never follows symlinks outside `<dataDir>`.
     */
    purgeUserData(botId: string, accountId: string): Promise<void>;
}
