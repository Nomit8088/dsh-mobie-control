/**
 * Host-side attachment staging for the `/mobile/v3` business connection (docs/shared/protocol.md §5.10).
 *
 * The phone never sends attachment bytes inside `session/send`: it streams them
 * with `attachment/begin|chunk|commit` and then cites the bridge-minted
 * `attachmentId` from an image/file prompt part. This service owns that staging
 * area:
 *
 *  - bytes are scoped to one authenticated device + binding and one session;
 *  - a staged upload is resumable after a dropped connection (`begin` is
 *    idempotent and returns `nextIndex`);
 *  - memory is bounded (per attachment, per prompt, and globally) so a phone
 *    cannot make the host pin unbounded buffers;
 *  - images stay in memory as canonical base64 until they expire; files are
 *    handed to the DSH Host `fileUploads` service at `commit` time and only the
 *    returned `receiptId` is retained.
 *
 * The class is deliberately free of DSH imports (the `fileUploads` dependency is
 * a structural interface) and of ambient time, so tests can drive it with a fake
 * clock and a fake upload service.
 */
import { type AttachmentKind, type ImageMediaType, type SendContentPart, type UploadedAttachment } from "@dsh-mobile/protocol";
import { type DsPromptContentPart } from "./sessions.ts";
/** The authenticated connection identity every attachment operation is scoped to. */
export interface AttachmentScope {
    /** Device id from the verified `hello` frame. */
    deviceId: string;
    /** Binding id from the verified `hello` frame. */
    bindingId: string;
    accountId?: string;
    authorize?: (sessionId: string) => void;
}
/**
 * Structural view of the DSH Host `fileUploads` service. We intentionally do not
 * import `@deepseek-ai/*` packages by name: the bridge must keep loading on DSH
 * versions whose type layout differs, and only the shape used here is required.
 */
export interface FileUploadsLike {
    uploadStream(input: {
        sessionId: string;
        data: AsyncIterable<Uint8Array>;
        name?: string;
    }): Promise<{
        receiptId: string;
        file?: unknown;
    }>;
}
export interface AttachmentLimits {
    /** Largest raw byte length a single attachment may declare. */
    maxBytes: number;
    /** Largest raw byte count accepted in one `attachment/chunk`. */
    chunkBytes: number;
    /** Largest number of image/file parts one prompt may cite. */
    maxCount: number;
    /** Lifetime of a staged upload and of a committed attachment. */
    ttlMs: number;
}
export interface AttachmentServiceOptions {
    /** Host `fileUploads`; absent on profiles that compose no attachment service. */
    fileUploads?: FileUploadsLike;
    /** Protocol limits; defaults to `DEFAULT_LIMITS`. */
    limits?: Partial<AttachmentLimits>;
    /** Injectable clock (tests). */
    now?: () => number;
    /** Concurrent in-progress uploads cap (staged records). Default 24. */
    maxActiveUploads?: number;
    /** Total reserved memory across staged + committed images. Default 64 MiB. */
    maxStagedBytes?: number;
    /** How long an expired record is kept so clients get `attachment/expired`. */
    expiryGraceMs?: number;
    /** Injectable id generator (tests). Must return `att_` + URL-safe chars. */
    newAttachmentId?: () => string;
    /** Diagnostics only: ids and byte counts, never payload bytes. */
    log?: (level: "info" | "warn", message: string) => void;
}
export interface BeginAttachmentArgs {
    uploadId: string;
    sessionId: string;
    kind: AttachmentKind;
    name?: string;
    mediaType?: ImageMediaType;
    byteLength: number;
}
export interface BeginAttachmentValue {
    uploadId: string;
    received: number;
    nextIndex: number;
    chunkBytes: number;
    expiresAt: number;
}
export interface ChunkAttachmentArgs {
    uploadId: string;
    index: number;
    data: string;
}
export interface ChunkAttachmentValue {
    received: number;
    nextIndex: number;
}
export interface ResolvePromptArgs {
    sessionId: string;
    content: readonly SendContentPart[];
}
export declare class AttachmentService {
    private readonly fileUploads;
    private readonly limits;
    private readonly now;
    private readonly maxActiveUploads;
    private readonly maxStagedBytes;
    private readonly expiryGraceMs;
    private readonly newAttachmentId;
    private readonly log;
    /** uploadId lookups, keyed by device + binding + uploadId. */
    private readonly uploads;
    /** prompt lookups by bridge-minted attachment id (includes expired tombstones). */
    private readonly attachmentIds;
    /** Declared byte lengths reserved by staged uploads and committed images. */
    private reservedBytes;
    private disposed;
    constructor(options?: AttachmentServiceOptions);
    /**
     * True when this host can serve the whole attachment surface. Images are
     * staged locally and do not need `fileUploads`, but the capability gates both
     * kinds, so a profile without the service must not advertise it.
     */
    get available(): boolean;
    /** Protocol limit advertised in `hello_ok.limits.attachmentChunkBytes`. */
    get chunkBytes(): number;
    /** Number of staged (not yet committed) uploads; diagnostics/tests. */
    get activeUploadCount(): number;
    /** Reserved bytes across staged uploads and committed images; diagnostics/tests. */
    get reservedByteCount(): number;
    /**
     * Start or resume one upload (protocol §5.10.2). Repeating the call with the
     * same uploadId, scope and parameters is idempotent; any identity mismatch is
     * `attachment/conflict` so a stale retry cannot capture another upload.
     */
    begin(args: BeginAttachmentArgs, scope: AttachmentScope): BeginAttachmentValue;
    /**
     * Append one chunk. `index` must equal the served `nextIndex`; re-sending the
     * previous index with byte-identical base64 returns the current progress
     * instead of failing, so a response lost on the wire is retried safely.
     */
    chunk(args: ChunkAttachmentArgs, scope: AttachmentScope): ChunkAttachmentValue;
    /**
     * Finalize an upload. Images are snapshotted as canonical base64; files are
     * streamed once to the DSH `fileUploads` service and only the receipt is kept.
     * Repeated calls return the same attachment id instead of uploading again.
     */
    commit(args: {
        uploadId: string;
    }, scope: AttachmentScope): Promise<UploadedAttachment>;
    /**
     * Drop a staged upload. Idempotent: an unknown/foreign/committed id is a
     * successful no-op, because abort may race with a retry or a completed commit.
     */
    abort(args: {
        uploadId: string;
    }, scope: AttachmentScope): Record<string, never>;
    /**
     * Map one `session/send` content array to the DSH prompt parts. Attachment
     * parts are resolved from committed records of the same device/binding/session;
     * bytes never travel in the `session/send` frame itself.
     */
    resolvePromptContent(args: ResolvePromptArgs, scope: AttachmentScope): DsPromptContentPart[];
    /**
     * Expire stale records. Payloads are dropped immediately (memory is the scarce
     * resource) but a lightweight tombstone answers `attachment/expired` for a
     * grace period. Called lazily by every operation and by the bridge's timer.
     */
    maintain(): void;
    /** Release all staged/committed bytes. Idempotent. */
    dispose(): void;
    retireSession(accountId: string | undefined, sessionId: string): void;
    private finalize;
    private requireRecord;
    private requireUploadId;
    private resolveMediaType;
    private assertScope;
    private assertUsable;
    private sweep;
    private expire;
    private releaseReservation;
    private remove;
}
