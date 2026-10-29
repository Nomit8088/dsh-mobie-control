import type { ImageMediaType } from "./methods.ts";
/** Optional, read-only durable image windows, independent of attachment uploads. */
export declare const CAP_SESSION_ATTACHMENT: "session/attachment";
export declare const SESSION_ATTACHMENT_LIMITS: {
    readonly maxBytes: number;
    readonly maxPixels: number;
    readonly maxDimension: 16384;
    readonly chunkBytes: number;
    readonly maxInFlight: 2;
    readonly cacheMaxBytes: number;
    readonly cacheMaxEntries: 4;
    readonly cacheTtlMs: 60000;
};
export interface SessionAttachmentArgs {
    sessionId: string;
    /** Host durable SHA-256 reference; never an upload att_ id or filesystem path. */
    attachmentId: string;
    offset?: number;
    length?: number;
}
export interface SessionAttachmentValue {
    attachmentId: string;
    mediaType: ImageMediaType;
    bytes: number;
    width: number;
    height: number;
    offset: number;
    /** Decoded bytes in this window; may be shorter than requested to fit the frame. */
    length: number;
    data: string;
    eof: boolean;
}
export declare const isDurableAttachmentId: (value: unknown) => value is string;
export declare function parseSessionAttachmentArgs(input: unknown): SessionAttachmentArgs;
export declare function parseSessionAttachmentValue(input: unknown): SessionAttachmentValue;
