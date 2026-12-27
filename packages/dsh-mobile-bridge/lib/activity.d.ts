import { type SessionActivitySendValue, type SessionActivityValue, type SessionActivityHistoryValue, type SessionJobChunk, type SessionJobOutputValue, type SessionJobKillValue } from "@dsh-mobile/protocol";
import { type SessionControllerLike } from "./sessions.ts";
export interface SubagentsLike {
    listDescendants(sessionId: string, signal?: AbortSignal): Promise<readonly Record<string, unknown>[]>;
    prompt?(request: {
        requestId: string;
        childSessionId: string;
        delivery: "steer";
        content: [{
            type: "text";
            text: string;
        }];
    }, signal: AbortSignal): Promise<{
        messageId: string;
    }>;
}
export interface JobsLike {
    list(caller?: string): readonly Record<string, unknown>[];
    get(id: string, caller?: string): Record<string, unknown>;
    readAt?(id: string, from: number, caller?: string): {
        chunks: readonly SessionJobChunk[];
        next: number;
        lossy: boolean;
    };
    kill?(id: string, caller?: string, reason?: string): "requested" | "already-finished";
}
export interface ActivityOptions {
    getService(name: string): unknown;
    maxFrameBytes?: number;
    timeoutMs?: number;
}
export type CaptureSubagent = (children: readonly string[]) => Promise<() => void>;
export declare class ActivityService {
    private readonly controller;
    private readonly options;
    constructor(controller: SessionControllerLike, options: ActivityOptions);
    private service;
    private subagents;
    get canSendSubagent(): boolean;
    get canReadSubagentHistory(): boolean;
    private jobs;
    get support(): SessionActivityValue["support"];
    private get budget();
    private signal;
    /** Cold-safe existence check. No prompt, resolveAgent, or Agent activation. */
    private assertSession;
    private catalog;
    private jobView;
    private ownedJob;
    list(args: {
        sessionId: string;
    }, scope?: {
        authorize(): void;
        canRead(sessionId: string): boolean;
    }): Promise<SessionActivityValue>;
    history(args: {
        sessionId: string;
        childSessionId: string;
        throughSeq?: number;
        beforeSeq?: number;
        maxMessages?: number;
    }, authorize?: () => void, canRead?: (sessionId: string) => boolean): Promise<SessionActivityHistoryValue>;
    sendSubagent(args: unknown, authorize: () => void, canRead: (sessionId: string) => boolean, connectionSignal: AbortSignal, captureSubagent?: CaptureSubagent): Promise<SessionActivitySendValue>;
    output(args: {
        sessionId: string;
        jobId: string;
        from?: number;
        maxBytes?: number;
    }, authorize?: () => void): Promise<SessionJobOutputValue>;
    kill(args: {
        sessionId: string;
        jobId: string;
        reason?: string;
    }, authorize?: () => void): Promise<SessionJobKillValue>;
}
