/**
 * Argument parsers, validators, method sets, and host-adapter glue extracted from bridge.ts.
 */
import { BridgeError, type AnswerValue, type ArchivedFilter, type AttachmentKind, type ImageMediaType, type QuestionAnswerItem, type QueueItemAction, type SendContentPart, type SessionSettingsPatch } from "@dsh-mobile/protocol";
export interface ValidatedSend {
    sessionId: string;
    requestId: string;
    mode: "queue" | "steer";
    content: SendContentPart[];
    clientTimeZone?: string;
}
export interface ValidatedAttachmentBegin {
    uploadId: string;
    sessionId: string;
    kind: AttachmentKind;
    name?: string;
    mediaType?: ImageMediaType;
    byteLength: number;
}
export declare const ORGANIZATION_CAPS: readonly string[];
export declare const PLATFORM_SESSION_METHODS: Set<string>;
export declare const PLATFORM_COLLECTION_METHODS: Set<string>;
export declare const PLATFORM_SHARED_METHODS: Set<string>;
export declare function asObject(value: unknown): Record<string, unknown>;
export declare function requireString(args: Record<string, unknown>, key: string): string;
export declare function optionalString(args: Record<string, unknown>, key: string): string | undefined;
export declare function optionalNumber(args: Record<string, unknown>, key: string): number | undefined;
export declare function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined;
export declare function parseArchivedFilter(args: Record<string, unknown>): ArchivedFilter | undefined;
/** Parse the RPC envelope only. PendingManager validates answers against the live question batch. */
export declare function parsePendingResponse(method: "approval/respond" | "question/respond", args: Record<string, unknown>, mode: "shared" | "exclusive"): {
    kind: "approval";
    payload: {
        value: AnswerValue;
    };
} | {
    kind: "question";
    payload: {
        answers: QuestionAnswerItem[];
    };
};
export declare function parseQueueAction(args: Record<string, unknown>): QueueItemAction;
export declare function platformBusinessError(code: string): BridgeError;
export declare function parseSendArgs(args: Record<string, unknown>): ValidatedSend;
export declare function parseUploadId(args: Record<string, unknown>, key?: string): string;
export declare function parseDeliverableTarget(args: Record<string, unknown>): {
    seq: number;
    index: number;
};
export declare function previewVersions(args: Record<string, unknown>): {
    expectedVersion?: string;
    expectedSourceVersion?: string;
};
export declare function previewWindow(args: Record<string, unknown>): {
    offset?: number;
    length?: number;
};
export declare function parseFilePurpose(value: unknown): "preview" | "download";
export declare function parseAttachmentBeginArgs(args: Record<string, unknown>): ValidatedAttachmentBegin;
export declare function parseAttachmentChunkArgs(args: Record<string, unknown>): {
    uploadId: string;
    index: number;
    data: string;
};
export declare function parseSettingsPatch(args: Record<string, unknown>): SessionSettingsPatch;
/** Adapter between cordis `tools/pre-execute` waterfall and the single-argument gate handler. */
export declare function preExecuteAdapter(handler: (toolName: string, args: Record<string, unknown>) => {
    kind: "ask";
    reason: string;
    displayReason?: string;
} | undefined): (exec: unknown, next: () => unknown) => unknown;
/** Build late business-endpoint report once `transport.start()` knows the advertised WS URL. */
export declare function platformBusinessEndpointReport(input: {
    available: boolean;
    wsUrl: string;
    spkiFingerprint: string;
}): {
    socketUrl: string;
    tlsSpkiSha256B64: string;
} | null;
