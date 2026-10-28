/**
 * Host-wide live append observer. Source contract verified against current
 * dsh-session/lib/types/index.d.ts (`session/event`) and types.d.ts (header,
 * TurnEndReasonMap): restored seeds do not publish; only committed live appends
 * enter here. No session scan/follow or Agent activation is needed.
 */
import { type NotificationSubscribeArgs, type NotificationSubscribeValue } from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";
interface NotificationSink extends MobileSink {
    readonly negotiatedCapabilities?: readonly string[];
}
interface Options {
    hostBootId: string;
    authorize(connection: NotificationSink): boolean;
    workspaceIdForSession?(id: string): string | undefined;
    capacity?: number;
}
export declare class NotificationService {
    private sequence;
    private readonly ring;
    private readonly subscribers;
    private readonly seen;
    private stopped;
    private readonly capacity;
    private readonly options;
    constructor(options: Options);
    private cursor;
    subscribe(connection: NotificationSink, args: NotificationSubscribeArgs): NotificationSubscribeValue;
    unsubscribe(id: string): void;
    dispose(): void;
    onSessionEvent(input: unknown, raw: unknown): void;
}
export {};
