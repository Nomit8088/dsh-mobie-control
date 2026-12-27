/**
 * Frame-budget trimming, leaf clipping, idempotency hash material, and timeout helpers
 * extracted from sessions.ts.
 */
import { type ImageMediaType, type OutboundFrame, type RawSessionEvent, type SessionRecord, type SessionSnapshot } from "@dsh-mobile/protocol";
export type DsPromptContentPart = {
    type: "text";
    text: string;
} | {
    type: "image";
    mediaType: ImageMediaType;
    data: string;
    name?: string;
} | {
    type: "file";
    receiptId: string;
};
export declare const BUDGET_FRAME_ID = "c_1_0123456789ab";
export declare function requestSignal(ms: number): AbortSignal;
export declare function truncateEventLeaves(event: RawSessionEvent, maxString?: number): {
    event: RawSessionEvent;
    truncated: boolean;
};
export declare function byteLength(value: unknown): number;
export declare function promptHashMaterial(content: readonly DsPromptContentPart[]): unknown;
export declare function fitSnapshotToBudget(subId: string, snapshot: SessionSnapshot, budget: number, log?: (level: string, message: string) => void): SessionSnapshot;
export declare function fitPageToBudget(records: SessionRecord[], budget: number): SessionRecord[];
/** Bound the caller even when a host read ignores cooperative cancellation. */
export declare function withTimeout<T>(promise: Promise<T>, ms: number, label: string, abort?: AbortController): Promise<T>;
export declare function measureOutboundFrameBytes(frame: OutboundFrame): number;
