import { type SessionAttachmentArgs, type SessionAttachmentValue } from "@dsh-mobile/protocol";
export interface SessionAttachmentControllerLike {
    attachment?(args: {
        sessionId: string;
        attachmentId: string;
    }): Promise<{
        attachment: unknown;
        data: unknown;
    }>;
}
export interface ImageReadContext {
    connectionId: string;
    generation: number;
    scope: {
        deviceId: string;
        bindingId: string;
    };
    requestId: string;
    authorize(): void;
}
/** A short, bounded immutable cache avoids re-reading a full host log for every
 * small wire window. Entries are scoped to the exact connection, binding,
 * generation, session and durable id; every release rechecks live authority. */
export declare class SessionAttachmentService {
    private readonly cache;
    private readonly pending;
    private disposed;
    private readonly controller;
    private readonly maxFrameBytes;
    private readonly now;
    constructor(controller: SessionAttachmentControllerLike, maxFrameBytes?: number, now?: () => number);
    get available(): boolean;
    private key;
    private prune;
    private publish;
    read(ctx: ImageReadContext, input: SessionAttachmentArgs): Promise<SessionAttachmentValue>;
    releaseConnection(connectionId: string): void;
    retireSession(connectionId: string, sessionId: string): void;
    dispose(): void;
}
